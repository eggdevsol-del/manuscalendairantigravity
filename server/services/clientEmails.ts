/**
 * Emails to clients about their quotes, bookings, payments and unread messages, and safety reports to
 * support. Each has a function that queues it, called in the transaction that made the change, and a
 * builder that writes it when it is sent, from what is true then: a quote withdrawn or a sitting moved
 * again while the email waited is not announced.
 *
 * Nothing goes between two people when one has blocked the other. That is asked when an email is queued
 * and again when it is sent.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { publicOrigin } from "../_core/publicOrigin";
import { cardTotalWords } from "../../shared/cardTotalWords";
import { REPORT_REASON_LABELS, type ReportReason } from "../../shared/safety";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { verifyBalanceToken } from "./depositToken";
import { emailAvailable } from "./email";
import type { EmailButton } from "./emailLayout";
import { formatWhen, toInstant, type NotifyDb } from "./notify";
import {
  OUTBOX_MAX_ATTEMPTS,
  type BuiltEmail,
  type ClientEmailKind,
  type EmailBuilders,
  type QueuedEmail,
} from "./outboxHandlers";
import { audText } from "./paymentAlerts";
import { neverSignedIn } from "./paymentLinkSend";
import { planZone } from "./planZone";
import { queueEmail, type QueueEmailResult } from "./queueEmail";
import { messagingBlocked } from "./safety";

/* ---------------------------------------------------------------- queueing */

/** A quote is waiting for the client. */
export const emailQuoteReady = (
  db: NotifyDb,
  quote: { planId: number; artistId: string; clientId: string }
): Promise<QueueEmailResult> =>
  queueEmail(db, {
    kind: "quote_ready_email",
    toUserId: quote.clientId,
    fromUserId: quote.artistId,
    ids: { planId: quote.planId },
    dedupeKey: `quote-${quote.planId}`,
  });

/** These sittings are now confirmed. Told once, whichever way they were confirmed. */
export async function emailBooked(
  db: NotifyDb,
  booking: {
    artistId: string;
    clientId: string | null | undefined;
    appointmentIds: readonly number[];
    /** The deposit paid by card for them, without the booking fee. */
    depositCents?: number;
  }
): Promise<QueueEmailResult> {
  const { artistId, clientId, depositCents = 0 } = booking;
  const appointmentIds = sorted(booking.appointmentIds);
  if (!clientId || clientId === artistId || !appointmentIds.length)
    return "no_address";
  return queueEmail(db, {
    kind: "booking_confirmed_email",
    toUserId: clientId,
    fromUserId: artistId,
    ids: { appointmentIds: appointmentIds.join(","), depositCents },
    dedupeKey: `booked-${appointmentIds[0]}`,
  });
}

/** The artist moved a sitting, or changed only when it ends (`from` and `to` the same). */
export async function emailMoved(
  db: NotifyDb,
  move: {
    appointmentId: number;
    artistId: string;
    clientId: string;
    from: Date;
    to: Date;
    end: Date;
  }
): Promise<QueueEmailResult> {
  if (move.clientId === move.artistId) return "no_address";
  return queueEmail(db, {
    kind: "sitting_moved_email",
    toUserId: move.clientId,
    fromUserId: move.artistId,
    ids: {
      appointmentId: move.appointmentId,
      from: +move.from,
      to: +move.to,
      end: +move.end,
    },
    // the time of the change too: a sitting moved away, back and away again is three moves
    dedupeKey: `moved-${move.appointmentId}-${+move.to}-${+move.end}-${Date.now()}`,
  });
}

/** The artist cancelled these sittings, in one go. */
export async function emailCancelled(
  db: NotifyDb,
  cancel: {
    artistId: string;
    clientId: string;
    appointmentIds: readonly number[];
    refund?: { amountCents: number; currency: string } | null;
  }
): Promise<QueueEmailResult> {
  const appointmentIds = sorted(cancel.appointmentIds);
  if (!appointmentIds.length || cancel.clientId === cancel.artistId)
    return "no_address";
  return queueEmail(db, {
    kind: "sitting_cancelled_email",
    toUserId: cancel.clientId,
    fromUserId: cancel.artistId,
    ids: {
      appointmentIds: appointmentIds.join(","),
      ...(cancel.refund
        ? {
            refundCents: cancel.refund.amountCents,
            currency: cancel.refund.currency,
          }
        : {}),
    },
    dedupeKey: `cancelled-${appointmentIds[0]}`,
  });
}

/** A refund the artist sent without cancelling anything. */
export const emailRefunded = (
  db: NotifyDb,
  refund: {
    refundId: string;
    artistId: string;
    clientId: string;
    amountCents: number;
    appointmentIds: readonly number[];
  }
): Promise<QueueEmailResult> =>
  queueEmail(db, {
    kind: "payment_refunded_email",
    toUserId: refund.clientId,
    fromUserId: refund.artistId,
    ids: {
      refundId: refund.refundId,
      amountCents: refund.amountCents,
      appointmentIds: sorted(refund.appointmentIds).join(","),
    },
    dedupeKey: `refund-${refund.refundId}`,
  });

/** A deposit that paid for a time or a quote that was already gone, sent back in full. */
export const emailUnbookedRefund = (
  db: NotifyDb,
  plan: {
    id: number;
    artistId: string;
    clientId: string;
    reason: "slot_taken" | "plan_closed";
  }
): Promise<QueueEmailResult> =>
  queueEmail(db, {
    kind: "payment_refunded_email",
    toUserId: plan.clientId,
    fromUserId: plan.artistId,
    ids: { planId: plan.id, reason: plan.reason },
    dedupeKey: `refund-plan-${plan.id}`,
  });

/** The artist asked for more on a sitting that was paid in full. `messageId` is its line in the thread. */
export const emailExtraCharge = (
  db: NotifyDb,
  charge: {
    messageId: number;
    appointmentId: number;
    artistId: string;
    clientId: string;
    amountCents: number;
  }
): Promise<QueueEmailResult> =>
  queueEmail(db, {
    kind: "extra_charge_email",
    toUserId: charge.clientId,
    fromUserId: charge.artistId,
    ids: {
      messageId: charge.messageId,
      appointmentId: charge.appointmentId,
      amountCents: charge.amountCents,
    },
    dedupeKey: `extra-${charge.messageId}`,
  });

/** A time offered to someone on the waitlist, or a last-minute time sent to chosen clients. */
export const emailTimeOffered = (
  db: NotifyDb,
  offer: {
    entryId: number;
    offerGroupId: string;
    artistId: string;
    clientId: string;
    expiresAt: Date;
  }
): Promise<QueueEmailResult> =>
  queueEmail(db, {
    kind: "time_offered_email",
    toUserId: offer.clientId,
    fromUserId: offer.artistId,
    ids: { entryId: offer.entryId, offerGroupId: offer.offerGroupId },
    dedupeKey: `offer-${offer.entryId}-${offer.offerGroupId}`,
    sendBefore: offer.expiresAt,
  });

/** How long a message waits to be read before an email says it is there. */
export const UNREAD_AFTER_MS = 15 * 60 * 1000;

/**
 * An artist's message to a client with an account: one email in 15 minutes unless it is read by then.
 * While that message stays unread, later ones in the conversation add no email of their own for a day.
 */
export async function emailIfUnread(
  db: NotifyDb,
  message: {
    messageId: number;
    conversationId: number;
    artistId: string;
    clientId: string;
  }
): Promise<QueueEmailResult> {
  if (!emailAvailable()) return "off";
  const { messageId, conversationId, clientId } = message;
  if (await unreadEmailCovers(db, conversationId, clientId)) return "duplicate";
  return queueEmail(db, {
    kind: "unread_messages_email",
    toUserId: clientId,
    fromUserId: message.artistId,
    ids: { conversationId, messageId },
    dedupeKey: `unread-${messageId}`,
    sendAfter: new Date(Date.now() + UNREAD_AFTER_MS),
  });
}

/** How long support has to be told of a report: longer than other emails, as nobody else is told. */
const REPORT_EMAIL_DAYS = 7;
/** A safety report for support to review. */
export const emailSafetyReport = (
  db: NotifyDb,
  reportId: number
): Promise<QueueEmailResult> =>
  queueEmail(db, {
    kind: "safety_report_email",
    toSupport: true,
    ids: { reportId },
    dedupeKey: `report-${reportId}`,
    sendBefore: new Date(Date.now() + REPORT_EMAIL_DAYS * 24 * 60 * 60 * 1000),
  });

/* ---------------------------------------------------------------- what the emails read */

const sorted = (ids: readonly number[]) =>
  [...new Set(ids)].sort((a, b) => a - b);
const idList = (value: unknown) =>
  String(value ?? "")
    .split(",")
    .map(Number)
    .filter(id => Number.isInteger(id) && id > 0);

/** Something a person typed, on one line and not too long to read. */
const oneLine = (text: string | null | undefined, max = 80) =>
  (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** The two people an email is between, or null when it must not go: one left, or one blocked the other. */
async function between(db: NotifyDb, artistId: string, clientId: string) {
  const [client] = await db
    .select({
      name: schema.users.name,
      loginMethod: schema.users.loginMethod,
      password: schema.users.password,
      clerkId: schema.users.clerkId,
      googleSub: schema.users.googleSub,
    })
    .from(schema.users)
    .where(eq(schema.users.id, clientId))
    .limit(1);
  if (!client || (await messagingBlocked(db, artistId, clientId))) return null;
  const [settings] = await db
    .select({
      businessName: schema.artistSettings.businessName,
      timeZone: schema.artistSettings.timeZone,
    })
    .from(schema.artistSettings)
    .where(eq(schema.artistSettings.userId, artistId))
    .limit(1);
  const [artist] = await db
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, artistId))
    .limit(1);
  const first = oneLine(client.name).split(" ")[0];
  return {
    hi: first ? `Hi ${first},` : "Hi,",
    artist:
      oneLine(settings?.businessName) || oneLine(artist?.name) || "your artist",
    timeZone: settings?.timeZone ?? null,
    /** False for someone their artist added who has never signed in: a link into Tattoi is no use. */
    signsIn: !neverSignedIn(client),
  };
}

const page = (label: string, path: string): EmailButton => ({
  label,
  url: `${publicOrigin()}${path}`,
});
const paragraphs = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join("\n\n");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Tue 22 Dec, 10:00 am to 1:00 pm" */
function span(start: string, end: string | null, zone: string | null) {
  const from = formatWhen(start, zone);
  if (!end || formatWhen(end, zone, "day") !== formatWhen(start, zone, "day"))
    return from;
  return `${from} to ${formatWhen(end, zone, "time")}`;
}
/** "All times are Brisbane time." */
const zoneLine = (zone: string | null | undefined) =>
  `All times are ${getBusinessTimezone(zone).split("/").pop()!.replace(/_/g, " ")} time.`;

const LISTED = 10;
const list = (lines: string[]) =>
  [
    ...lines.slice(0, LISTED),
    ...(lines.length > LISTED ? [`and ${lines.length - LISTED} more`] : []),
  ].join("\n");

const REFUND_TIME = "Refunds usually show within 5 to 10 business days.";

const readSittings = (db: NotifyDb, ids: number[]) =>
  ids.length
    ? db
        .select()
        .from(schema.appointments)
        .where(inArray(schema.appointments.id, ids))
        .then(rows =>
          rows.sort((a, b) => +toInstant(a.startTime) - +toInstant(b.startTime))
        )
    : Promise.resolve([]);

const isRead = (readBy: string | null | undefined, userId: string) => {
  try {
    const readers = JSON.parse(readBy || "[]");
    return Array.isArray(readers) && readers.includes(userId);
  } catch {
    return false;
  }
};

/**
 * True when an email already tells the client about something still unread in this conversation: one
 * waiting to go, or sent in the last day. `before` leaves out that message's own email and later ones.
 */
async function unreadEmailCovers(
  db: NotifyDb,
  conversationId: number,
  clientId: string,
  before?: number
): Promise<boolean> {
  const outbox = schema.notificationOutbox;
  const rows = await db
    .select({
      status: outbox.status,
      attemptCount: outbox.attemptCount,
      payloadJson: outbox.payloadJson,
    })
    .from(outbox)
    .where(
      and(
        eq(outbox.eventType, "unread_messages_email" satisfies ClientEmailKind),
        sql`JSON_EXTRACT(${outbox.payloadJson}, '$.ids.conversationId') = ${conversationId}`
      )
    )
    .orderBy(desc(outbox.id))
    .limit(3);
  for (const row of rows) {
    const payload = JSON.parse(row.payloadJson) as QueuedEmail;
    const messageId = Number(payload.ids.messageId);
    const closedUnsent =
      row.status === "failed" &&
      Number(row.attemptCount ?? 0) >= OUTBOX_MAX_ATTEMPTS;
    if (
      closedUnsent ||
      (before !== undefined && messageId >= before) ||
      !(Date.parse(payload.sendBefore) > Date.now())
    )
      continue;
    const [message] = await db
      .select({ readBy: schema.messages.readBy })
      .from(schema.messages)
      .where(eq(schema.messages.id, messageId))
      .limit(1);
    if (message && !isRead(message.readBy, clientId)) return true;
  }
  return false;
}

/* ---------------------------------------------------------------- the emails */

/** The refund of a deposit that booked nothing. */
async function unbookedRefund(
  db: NotifyDb,
  planId: number,
  reason: unknown
): Promise<BuiltEmail | null> {
  const [plan] = await db
    .select()
    .from(schema.sessionPlans)
    .where(eq(schema.sessionPlans.id, planId))
    .limit(1);
  const people = plan && (await between(db, plan.artistId, plan.clientId));
  if (!people || plan.status !== "refunded") return null;
  const why =
    reason === "slot_taken"
      ? `The time you chose with ${people.artist} was taken just before your payment, so nothing was booked.`
      : plan.source === "booknow"
        ? `The time held for you with ${people.artist} ended just before your payment, so nothing was booked.`
        : `Your quote from ${people.artist} was closed just before your payment, so nothing was booked.`;
  return {
    subject: "Your deposit is being refunded",
    body: paragraphs(
      people.hi,
      `${why} Everything you paid is being refunded to your card.`,
      REFUND_TIME,
      people.signsIn && `You can message ${people.artist} about another time.`
    ),
    ...(people.signsIn
      ? {
          button: plan.conversationId
            ? page("Open the conversation", `/chat/${plan.conversationId}`)
            : page("See your bookings", "/bookings"),
        }
      : {}),
  };
}

export const clientEmails: EmailBuilders<ClientEmailKind> = {
  quote_ready_email: async (db, ids) => {
    const [plan] = await db
      .select()
      .from(schema.sessionPlans)
      .where(eq(schema.sessionPlans.id, Number(ids.planId)))
      .limit(1);
    if (!plan || plan.status !== "pending" || !plan.conversationId) return null;
    const held = plan.expiresAt ? toInstant(plan.expiresAt) : null;
    if (held && +held <= Date.now()) return null;
    const people = await between(db, plan.artistId, plan.clientId);
    if (!people?.signsIn) return null;
    const items = await db
      .select()
      .from(schema.sessionPlanItems)
      .where(eq(schema.sessionPlanItems.sessionPlanId, plan.id))
      .orderBy(asc(schema.sessionPlanItems.sessionIndex));
    const [message] = plan.messageId
      ? await db
          .select({ metadata: schema.messages.metadata })
          .from(schema.messages)
          .where(eq(schema.messages.id, plan.messageId))
          .limit(1)
      : [];
    const zone = planZone(message?.metadata, people.timeZone);
    const project = oneLine(plan.projectName);
    const name = capital(people.artist);
    return {
      subject: `${name} sent you a quote`,
      body: paragraphs(
        people.hi,
        `${name} has sent you a quote${project ? ` for ${project}` : ""}.`,
        items.length > 0 &&
          `${list(items.map(item => formatWhen(item.startsAt, zone)))}\n${zoneLine(zone)}`,
        [
          `Estimate: ${audText(plan.totalEstimateCents)}`,
          plan.depositTotalCents > 0 &&
            `Deposit to book: ${audText(plan.depositTotalCents)}. Paying by card adds a booking fee, shown before you pay.`,
        ]
          .filter(Boolean)
          .join("\n"),
        held
          ? `These dates are held for you until ${formatWhen(held, zone)}.`
          : "These dates are not held, so someone else can still book them until you pay the deposit."
      ),
      button: page("See the quote", `/chat/${plan.conversationId}`),
    };
  },

  booking_confirmed_email: async (db, ids) => {
    const rows = (await readSittings(db, idList(ids.appointmentIds))).filter(
      row =>
        row.status === "confirmed" && +toInstant(row.startTime) > Date.now()
    );
    const first = rows[0];
    if (!first) return null;
    const people = await between(db, first.artistId, first.clientId);
    if (!people) return null;
    const deposit = Number(ids.depositCents) || 0;
    return {
      subject: `Your booking with ${people.artist} is confirmed`,
      body: paragraphs(
        people.hi,
        `Your ${rows.length === 1 ? "sitting" : `${rows.length} sittings`} with ${people.artist} ${rows.length === 1 ? "is" : "are"} booked.`,
        `${list(rows.map(row => span(row.startTime, row.endTime, row.timeZone)))}\n${zoneLine(first.timeZone)}`,
        deposit > 0 && `Deposit paid: ${audText(deposit)}`,
        people.signsIn &&
          "Your booking in Tattoi shows what is left to pay and any forms to sign."
      ),
      ...(people.signsIn
        ? { button: page("See your booking", "/bookings") }
        : {}),
    };
  },

  sitting_moved_email: async (db, ids) => {
    const [row] = await readSittings(db, idList(ids.appointmentId));
    if (!row || !["pending", "confirmed"].includes(row.status)) return null;
    const start = +toInstant(row.startTime);
    const endOnly = Number(ids.from) === Number(ids.to);
    // changed again since: that change has an email of its own
    if (
      start !== Number(ids.to) ||
      start <= Date.now() ||
      (endOnly && +toInstant(row.endTime) !== Number(ids.end))
    )
      return null;
    const people = await between(db, row.artistId, row.clientId);
    if (!people) return null;
    return {
      subject: endOnly
        ? `Your sitting with ${people.artist} has a new finish time`
        : `Your sitting with ${people.artist} has moved`,
      body: paragraphs(
        people.hi,
        endOnly
          ? `${capital(people.artist)} changed when your sitting ends.`
          : `${capital(people.artist)} moved your sitting.`,
        [
          !endOnly && `Was: ${formatWhen(Number(ids.from), row.timeZone)}`,
          `Now: ${span(row.startTime, row.endTime, row.timeZone)}`,
          zoneLine(row.timeZone),
        ]
          .filter(Boolean)
          .join("\n"),
        `If this time does not suit you, message ${people.artist}.`
      ),
      ...(people.signsIn
        ? { button: page("See your booking", "/bookings") }
        : {}),
    };
  },

  sitting_cancelled_email: async (db, ids) => {
    const rows = (await readSittings(db, idList(ids.appointmentIds))).filter(
      row => row.status === "cancelled"
    );
    const first = rows[0];
    if (!first) return null;
    const people = await between(db, first.artistId, first.clientId);
    if (!people) return null;
    const refund = Number(ids.refundCents) || 0;
    const currency = String(ids.currency ?? "aud").toUpperCase();
    const amount =
      currency === "AUD"
        ? audText(refund)
        : `${(refund / 100).toFixed(2)} ${currency}`;
    const one = rows.length === 1;
    return {
      subject: `Your ${one ? "sitting" : "sittings"} with ${people.artist} ${one ? "is" : "are"} cancelled`,
      body: paragraphs(
        people.hi,
        `${one ? "This sitting" : `These ${rows.length} sittings`} with ${people.artist} ${one ? "has" : "have"} been cancelled:`,
        `${list(rows.map(row => formatWhen(row.startTime, row.timeZone)))}\n${zoneLine(first.timeZone)}`,
        refund > 0
          ? `${amount} is being refunded to your card. ${REFUND_TIME}`
          : `If you have paid for ${one ? "it" : "them"}, ask ${people.artist} what happens to that payment.`
      ),
      ...(people.signsIn
        ? {
            button: first.conversationId
              ? page("Open the conversation", `/chat/${first.conversationId}`)
              : page("See your bookings", "/bookings"),
          }
        : {}),
    };
  },

  payment_refunded_email: async (db, ids) => {
    if (ids.planId) return unbookedRefund(db, Number(ids.planId), ids.reason);
    const rows = await readSittings(db, idList(ids.appointmentIds));
    const first = rows[0];
    const amount = Number(ids.amountCents) || 0;
    if (!first || amount <= 0) return null;
    const people = await between(db, first.artistId, first.clientId);
    if (!people) return null;
    const { stillBookedText } = await import("./refundNotice");
    const conversationId = rows.find(row => row.conversationId)?.conversationId;
    return {
      subject: `Your refund from ${people.artist} is on its way`,
      body: paragraphs(
        people.hi,
        `${capital(people.artist)} sent you a refund. ${audText(amount)} is being refunded to your card. ${REFUND_TIME}`,
        stillBookedText(rows)
      ),
      ...(people.signsIn
        ? {
            button: conversationId
              ? page("Open the conversation", `/chat/${conversationId}`)
              : page("See your bookings", "/bookings"),
          }
        : {}),
    };
  },

  extra_charge_email: async (db, ids) => {
    const [row] = await readSittings(db, idList(ids.appointmentId));
    const [message] = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, Number(ids.messageId)))
      .limit(1);
    // paid, cancelled, or a no-show since: there is nothing to pay on that link
    if (
      !row ||
      !message ||
      ["cancelled", "no-show"].includes(row.status) ||
      !(Number(row.remainingBalanceCents) > 0)
    )
      return null;
    const people = await between(db, row.artistId, row.clientId);
    if (!people) return null;
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(message.metadata || "{}") || {};
    } catch {
      /* the amount and the conversation are enough */
    }
    const what = oneLine(String(meta.sittingTitle ?? ""), 200);
    const amount = Number(ids.amountCents) || 0;
    const link = paymentPage(meta.checkoutUrl, row.id);
    if (!link && !people.signsIn) return null;
    return {
      subject: `Payment request from ${people.artist}`,
      body: paragraphs(
        people.hi,
        `${capital(people.artist)} has asked for an extra payment for your sitting on ${formatWhen(row.startTime, row.timeZone)}.`,
        what && `For: ${what}`,
        `By card you pay ${cardTotalWords(amount)}.`,
        `If you were not expecting this, ask ${people.artist} before you pay.`
      ),
      button:
        link ??
        page("Open the conversation", `/chat/${message.conversationId}`),
    };
  },

  time_offered_email: async (db, ids) => {
    const [entry] = await db
      .select()
      .from(schema.waitlistEntries)
      .where(eq(schema.waitlistEntries.id, Number(ids.entryId)))
      .limit(1);
    if (
      !entry?.startsAt ||
      !entry.expiresAt ||
      entry.status !== "offered" ||
      entry.offerGroupId !== ids.offerGroupId ||
      +toInstant(entry.expiresAt) <= Date.now()
    )
      return null;
    const people = await between(db, entry.artistId, entry.clientId);
    if (!people?.signsIn) return null;
    const zone = people.timeZone;
    return {
      subject: `${capital(people.artist)} has a time for you`,
      body: paragraphs(
        people.hi,
        entry.source === "slot_offer"
          ? `${capital(people.artist)} has a last-minute time free.`
          : `You are on ${people.artist}’s waitlist, and a time has opened up.`,
        `${formatWhen(entry.startsAt, zone)}\n${zoneLine(zone)}`,
        `Review it before ${formatWhen(entry.expiresAt, zone)}. It may be offered to others too, and goes to the first person to book it.`
      ),
      button: page(
        "Review the time",
        entry.source === "slot_offer"
          ? `/chat/${entry.conversationId}`
          : "/waitlist"
      ),
    };
  },

  unread_messages_email: async (db, ids) => {
    const messageId = Number(ids.messageId);
    const conversationId = Number(ids.conversationId);
    const [message] = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, messageId))
      .limit(1);
    const [conversation] = await db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, conversationId))
      .limit(1);
    const clientId = conversation?.clientId;
    if (!message || !clientId || isRead(message.readBy, clientId)) return null;
    // two messages sent at the same moment can each have queued one
    if (await unreadEmailCovers(db, conversationId, clientId, messageId))
      return null;
    const people = await between(db, conversation.artistId, clientId);
    if (!people?.signsIn) return null;
    const name = capital(people.artist);
    return {
      subject: `${name} sent you a message`,
      body: paragraphs(
        people.hi,
        `${name} sent you a message in Tattoi that you have not read yet.`
      ),
      button: page("Read the message", `/chat/${conversationId}`),
    };
  },

  safety_report_email: async (db, ids) => {
    const [report] = await db
      .select()
      .from(schema.userReports)
      .where(eq(schema.userReports.id, Number(ids.reportId)))
      .limit(1);
    if (!report || report.status !== "open") return null;
    const reason =
      REPORT_REASON_LABELS[report.reason as ReportReason] ?? report.reason;
    return {
      // SUPPORT_EMAIL may send reports somewhere other than the public help address
      to: process.env.SUPPORT_EMAIL,
      subject: `Tattoi report #${report.id}: ${reason}`,
      body: [
        `Report #${report.id} needs review.`,
        `Reason: ${reason}`,
        `Reporter: ${report.reporterId || "account deleted"}`,
        `Reported user: ${report.reportedUserId || "not given"}`,
        `Conversation: ${report.conversationId || "none"}`,
        `Message: ${report.messageId || "none"}`,
        `Artist profile: ${report.artistSlug || "none"}`,
        `Details: ${report.details || "none given"}`,
      ].join("\n"),
    };
  },
};

/**
 * The payment page a request's line in the thread links to. The line can be edited, so the link is used
 * only when it carries this server's own token for this sitting, and always on this site's address.
 */
function paymentPage(url: unknown, appointmentId: number): EmailButton | null {
  try {
    const token = new URL(String(url)).searchParams.get("token") ?? "";
    const checked = verifyBalanceToken(token);
    if (!checked.valid || checked.bookingId !== appointmentId) return null;
    return page(
      "Pay by card",
      `/balance/${appointmentId}?token=${encodeURIComponent(token)}`
    );
  } catch {
    return null;
  }
}
