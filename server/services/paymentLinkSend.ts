/**
 * Tells a client about a payment link their artist sent, every way that is open to them: a payment card
 * in the conversation, an email when email is set up here, and an alert on their devices. Everything is
 * written through the caller's transaction, so a send that rolls back tells nobody.
 *
 * A block between the two people stops the alert and the email, as it does for everything one of them
 * sends the other. The card is still written, because the balance is still owed and bookings and
 * payments carry on.
 *
 * It answers with the ways that were really used, for the artist's confirmation:
 *   conversation  the card is there and the client has an account to open it with
 *   email         an email was queued (never while email is not set up)
 *   alert         an alert was queued and a browser of theirs has alerts on. The iPhone and Android apps
 *                 are only known to the push service, so an alert that reaches only an app is not claimed.
 */
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { cardTotalWords } from "../../shared/cardTotalWords";
import type { PaymentLinkReach } from "../../shared/paymentLinkReach";
import { emailAvailable } from "./email";
import {
  formatWhen,
  postSystemMessage,
  queuePush,
  type NotifyDb,
} from "./notify";
import { messagingBlocked } from "./safety";

export interface PaymentLinkSend {
  artistId: string;
  artistName: string | null | undefined;
  sitting: {
    id: number;
    clientId: string;
    conversationId?: number | null;
    title?: string | null;
    startTime?: string | null;
    timeZone?: string | null;
  };
  /** What is asked for, before the booking fee. */
  amountCents: number;
  /** The page it is paid on, as a full address. */
  url: string;
  /** payment_requests.id, for a /pay/ link. */
  requestId?: number;
  /** When the link stops working, for the email. */
  expiresAt?: Date | null;
}

/** Never signed in: a card in the conversation cannot reach them (userService.getClientRelationships). */
export const neverSignedIn = (client: {
  loginMethod: string | null;
  password: string | null;
  clerkId: string | null;
  googleSub: string | null;
}) =>
  !client.password &&
  !client.clerkId &&
  !client.googleSub &&
  (client.loginMethod === null || client.loginMethod === "imported");

export async function tellPaymentLink(
  db: NotifyDb,
  link: PaymentLinkSend
): Promise<PaymentLinkReach> {
  const { sitting, amountCents, artistId } = link;
  const artist = link.artistName?.trim() || "your artist";
  const total = cardTotalWords(amountCents);
  const [client] = await db
    .select({
      name: schema.users.name,
      email: schema.users.email,
      loginMethod: schema.users.loginMethod,
      password: schema.users.password,
      clerkId: schema.users.clerkId,
      googleSub: schema.users.googleSub,
    })
    .from(schema.users)
    .where(eq(schema.users.id, sitting.clientId))
    .limit(1);

  if (sitting.conversationId)
    await postSystemMessage(db, {
      conversationId: sitting.conversationId,
      senderId: artistId,
      text: `Payment request: ${total}, to pay the balance for ${sitting.title || "your sitting"} by card.`,
      metadata: {
        type: "payment_request",
        amountCents,
        bookingId: sitting.id,
        ...(link.requestId ? { requestId: link.requestId } : {}),
        sittingTitle: sitting.title || "Final balance",
        // on the sitting's own clock; the current card works these out itself
        ...(sitting.startTime
          ? {
              sittingDate: formatWhen(
                sitting.startTime,
                sitting.timeZone,
                "day"
              ),
              sittingTime: formatWhen(
                sitting.startTime,
                sitting.timeZone,
                "time"
              ),
            }
          : {}),
      },
    });

  const queued = await queuePush(db, {
    toUserId: sitting.clientId,
    fromUserId: artistId,
    title: "Payment request",
    body: `Pay ${total}, for your sitting with ${artist}`,
    url: link.url,
    data: {
      type: "payment_request",
      appointmentId: sitting.id,
      ...(sitting.conversationId
        ? { conversationId: sitting.conversationId }
        : {}),
    },
  });
  const [browser] = queued
    ? await db
        .select({ id: schema.pushSubscriptions.id })
        .from(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.userId, sitting.clientId))
        .limit(1)
    : [];

  const to = client?.email?.trim();
  const email =
    !!to &&
    to.includes("@") &&
    emailAvailable() &&
    !(await messagingBlocked(db, artistId, sitting.clientId));
  if (email) {
    const hi = client?.name?.trim()
      ? `Hi ${client.name.trim().split(/\s+/)[0]}, `
      : "";
    const when = sitting.startTime
      ? ` on ${formatWhen(sitting.startTime, sitting.timeZone, "dayTime")}`
      : "";
    const until = link.expiresAt
      ? `\n\nThis link works until ${formatWhen(link.expiresAt, sitting.timeZone, "dayTime")}.`
      : "";
    await db.insert(schema.notificationOutbox).values({
      eventType: "email",
      status: "pending",
      payloadJson: JSON.stringify({
        to,
        subject: `Payment request from ${artist}`,
        body: `${hi}${artist} has asked you to pay the balance for your sitting${when}.\n\nYou pay ${total}. Pay by card here:\n${link.url}${until}\n\nIf you've already arranged payment with ${artist}, you can ignore this message.`,
      }),
    });
  }
  return {
    conversation:
      !!sitting.conversationId && !(client && neverSignedIn(client)),
    email,
    alert: !!browser,
  };
}
