/**
 * What an artist is told about a deposit or a payment their client says they made.
 *
 * Every alert is a line in the conversation (which moves it up the inbox) and one push queued in
 * notification_outbox. Both are written through the caller's transaction, so they exist only once the
 * payment has committed, and once only: a repeated webhook stops before it reaches them. The outbox
 * worker sends the push later, outside the payment.
 *
 * Money alerts are about the artist's own business, so a block between the two people does not stop
 * them (blocking never affects bookings and payments): the push goes from the artist to the artist.
 */
import { eq, inArray } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { emailBooked } from "./clientEmails";
import { isDeadlock } from "./publicSlug";
import { formatWhen, postSystemMessage, queuePush, toInstant } from "./notify";

/** "A$1,200.00" */
export const audText = (cents: number) =>
  `A$${(cents / 100).toLocaleString("en-AU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/**
 * Runs an alert so that its failure never undoes or refuses the payment it is about. A deadlock is the
 * exception: InnoDB has already rolled the whole transaction back, so carrying on would save half a
 * payment. It is thrown, and Stripe's retry runs the payment again.
 */
export async function alertSafely(
  what: string,
  work: () => Promise<unknown>
): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (isDeadlock(error)) throw error;
    console.error(`[paymentAlerts] Could not queue: ${what}`, error);
  }
}

/** The client's name as the artist knows it. */
export async function payerName(
  db: any,
  clientId: string | null | undefined,
  typed?: string | null
): Promise<string> {
  if (clientId) {
    const [person] = await db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, clientId))
      .limit(1);
    if (person?.name?.trim()) return person.name.trim();
  }
  return typed?.trim() || "Your client";
}

/** "Tue 22 Dec, 10:00 am and 2 more sittings"; empty for a payment with no sitting. */
export function sittingsText(
  sittings: readonly { startsAt: string; timeZone?: string | null }[],
  timeZone: string | null | undefined
): string {
  const first = [...sittings].sort(
    (a, b) => +toInstant(a.startsAt) - +toInstant(b.startsAt)
  )[0];
  if (!first) return "";
  const more = sittings.length - 1;
  return `${formatWhen(first.startsAt, first.timeZone || timeZone)}${
    more ? ` and ${more} more ${more === 1 ? "sitting" : "sittings"}` : ""
  }`;
}

export interface DepositPaid {
  artistId: string;
  clientId: string | null;
  /** The name typed on the request, for someone with no account yet. */
  clientName?: string | null;
  conversationId: number | null;
  /** The deposit itself, without the booking fee. 0 when the client's credit covered it. */
  amountCents: number;
  sittings: readonly { startsAt: string; timeZone?: string | null }[];
  timeZone: string | null | undefined;
  /** Where the alert opens when there is no conversation. */
  url: string;
  data?: Record<string, unknown>;
}

/** Tells the artist a deposit was paid and what it booked. Never throws except on a deadlock. */
export async function tellDepositPaid(db: any, paid: DepositPaid) {
  await alertSafely("deposit paid", async () => {
    const name = await payerName(db, paid.clientId, paid.clientName);
    const when = sittingsText(paid.sittings, paid.timeZone);
    const covered = paid.amountCents <= 0;
    const amount = audText(paid.amountCents);
    await queuePush(db, {
      toUserId: paid.artistId,
      fromUserId: paid.artistId,
      title: covered ? "Booking confirmed" : "Deposit paid",
      body: `${[name, when].filter(Boolean).join(", ")}. ${covered ? "Their offer covered the deposit." : `${amount} paid.`}`,
      url: paid.conversationId ? `/chat/${paid.conversationId}` : paid.url,
      data: { type: "deposit_paid", ...paid.data },
    });
    if (paid.conversationId)
      await postSystemMessage(db, {
        conversationId: paid.conversationId,
        senderId: paid.clientId || paid.artistId,
        text: `${covered ? "Booking confirmed, deposit covered by an offer" : `Deposit paid: ${amount}`}${when ? `. Booked for ${when}` : ""}.`,
        metadata: {
          type: "deposit_paid",
          amountCents: paid.amountCents,
          ...paid.data,
        },
      });
  });
}

/**
 * A deposit paid by link: tells the artist, or, when the payment did not match its booking and nothing
 * was confirmed, asks them to look at it.
 */
export async function tellLinkDepositPaid(
  db: any,
  opts: {
    lead: {
      id: number;
      artistId: string;
      clientId?: string | null;
      clientName?: string | null;
      conversationId?: number | null;
    };
    amountCents: number;
    needsReview: boolean;
    appointmentIds: number[];
  }
) {
  const { lead } = opts;
  await alertSafely("link deposit", async () => {
    if (opts.needsReview) {
      const name = await payerName(db, lead.clientId, lead.clientName);
      await queuePush(db, {
        toUserId: lead.artistId,
        fromUserId: lead.artistId,
        title: "Check this deposit",
        body: `${name} paid ${audText(opts.amountCents)}, but it did not match a booking, so nothing was confirmed. Check their dates.`,
        url: lead.conversationId
          ? `/chat/${lead.conversationId}`
          : `/lead/${lead.id}`,
        data: { type: "deposit_review", leadId: lead.id },
      });
      return;
    }
    const sittings = opts.appointmentIds.length
      ? await db
          .select({
            startsAt: schema.appointments.startTime,
            timeZone: schema.appointments.timeZone,
          })
          .from(schema.appointments)
          .where(inArray(schema.appointments.id, opts.appointmentIds))
      : [];
    const [settings] = await db
      .select({ timeZone: schema.artistSettings.timeZone })
      .from(schema.artistSettings)
      .where(eq(schema.artistSettings.userId, lead.artistId))
      .limit(1);
    await tellDepositPaid(db, {
      artistId: lead.artistId,
      clientId: lead.clientId ?? null,
      clientName: lead.clientName,
      conversationId: lead.conversationId ?? null,
      amountCents: opts.amountCents,
      sittings,
      timeZone: settings?.timeZone,
      url: `/lead/${lead.id}`,
      data: { leadId: lead.id },
    });
  });
  if (!opts.needsReview)
    await tellClientBooked(db, {
      artistId: lead.artistId,
      clientId: lead.clientId,
      appointmentIds: opts.appointmentIds,
      depositCents: opts.amountCents,
    });
}

/**
 * Emails the client that their sittings are confirmed, once. Call it in the transaction that confirms
 * them. A failure never undoes the booking or its payment.
 */
export const tellClientBooked = (
  db: any,
  booking: Parameters<typeof emailBooked>[1]
) => alertSafely("booking confirmed email", () => emailBooked(db, booking));

/** What tellBalancePaid needs to know of the sitting that was paid. */
export interface PaidSitting {
  id: number;
  artistId: string;
  clientId: string | null;
  conversationId?: number | null;
}

/**
 * Tells the artist a balance was paid, the same way whichever page or link it was paid from: one
 * "Payment received" with the client's name and the amount, without the booking fee. An offer is
 * mentioned only when one was used. Money that was not owed any more gets "Check this payment"
 * instead, so one payment is never announced twice. Call it once, in the transaction that records the
 * payment: a repeated webhook stops before it gets here. Never throws except on a deadlock.
 */
export async function tellBalancePaid(
  db: any,
  paid: {
    sitting: PaidSitting;
    /** What the client paid by card towards the balance. 0 when an offer covered it all. */
    amountCents: number;
    /** What an offer took off, by discount or credit. */
    offerCents?: number;
    /** Paid on a link that had closed, or for more than the sitting still owed. */
    overpaid?: boolean;
  }
) {
  const { sitting, amountCents } = paid;
  const offerCents = paid.offerCents ?? 0;
  await alertSafely("balance paid", async () => {
    const name = await payerName(db, sitting.clientId);
    const alert = paid.overpaid
      ? {
          title: "Check this payment",
          body: `${name} paid ${audText(amountCents)} by card, but this sitting may not have owed all of it. Check it, and refund any extra from Money.`,
          url: "/money",
          type: "payment_overpaid",
        }
      : {
          title: amountCents > 0 ? "Payment received" : "Balance settled",
          body:
            amountCents > 0
              ? `${name} paid ${audText(amountCents)}${offerCents > 0 ? ` and used an offer for ${audText(offerCents)}` : ""}.`
              : `${name} used an offer for the ${audText(offerCents)} balance.`,
          url: sitting.conversationId
            ? `/chat/${sitting.conversationId}`
            : "/money",
          type: "payment_received",
        };
    await queuePush(db, {
      toUserId: sitting.artistId,
      fromUserId: sitting.artistId,
      title: alert.title,
      body: alert.body,
      url: alert.url,
      data: { type: alert.type, appointmentId: sitting.id },
    });
  });
}

/**
 * The client says they paid by bank or in cash. The conversation gets a line and the artist a push
 * asking them to check it. The caller has checked, under its lock, that this report is new.
 */
export async function tellPaymentReported(
  db: any,
  report: {
    kind: "deposit" | "balance";
    artistId: string;
    clientId: string | null;
    clientName?: string | null;
    conversationId: number | null;
    amountCents: number;
    method: "bank" | "cash";
    /** Where the artist checks it and marks it paid. */
    url: string;
    data: Record<string, unknown>;
  }
) {
  const name = await payerName(db, report.clientId, report.clientName);
  const how = report.method === "bank" ? "by bank transfer" : "in cash";
  const amount =
    report.amountCents > 0 ? ` ${audText(report.amountCents)}` : "";
  if (report.conversationId)
    await postSystemMessage(db, {
      conversationId: report.conversationId,
      senderId: report.clientId || report.artistId,
      text: `${name} says they paid the ${report.kind}${amount ? ` of${amount}` : ""} ${how}. Waiting for the artist to check it.`,
      metadata: {
        type: `${report.kind}_claim`,
        paymentMethod: report.method,
        ...report.data,
      },
    });
  await queuePush(db, {
    toUserId: report.artistId,
    fromUserId: report.artistId,
    title: "Check a payment",
    body: `${name} says they paid${amount} ${how}. Check it, then mark it paid.`,
    url: report.url,
    data: { type: `${report.kind}_claim`, ...report.data },
  });
}
