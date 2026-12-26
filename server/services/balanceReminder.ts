/**
 * Balance Payment Reminder Service
 *
 * On the morning of a sitting, sends the client a secure payment link for the remaining balance by
 * email, SMS and push (whichever are available for that client), once.
 *
 * Who: only artists whose balance link is on (artistSettings.sendAutomatedReminders, 1 by default and
 * for artists who never saved settings). An artist who turned it off sends nothing.
 *
 * When: on the sitting's own clock (appointments.timeZone), on the sitting's date, from the artist's
 * reminderHour (default 7, so 7 am Brisbane is today's 21:00 UTC). A sitting that starts before that
 * hour is not skipped: it gets the link two hours before it starts, but not before 7 am (or the
 * artist's own hour when that is earlier). Runs on every scheduler tick.
 *
 * Blocks: nothing is sent while either person has blocked the other.
 *
 * Once: each sitting is claimed in the database before anything is sent, with
 *   UPDATE appointments SET reminderSent = 2 WHERE id = ? AND (reminderSent IS NULL OR reminderSent = 0) ...
 * so two server instances, a restart or an overlapping run never send it twice. After sending it becomes
 * 1. A text whose delivery is unknown (sendOfferSms throws UncertainSmsError) counts as sent, so it is
 * never resent automatically. If nothing got through it goes back to 0 with balanceReminderRetryAt an
 * hour on, which every instance honours. Both of those writes only change a row still at 2, so a
 * sitting that moved while it was being reminded (updateAppointment puts reminderSent back to 0) keeps
 * its 0 and is reminded again for its new time; one found moved after the claim is not sent at all.
 */
import { getDb } from "./core";
import { and, asc, eq, gt, gte, isNull, lt, lte, or } from "drizzle-orm";
import {
  appointments,
  artistSettings,
  paymentMethodSettings,
  users,
} from "../../drizzle/schema";
import { createBalanceToken } from "./depositToken";
import { sendEmail } from "./email";
import {
  deliveryAvailability,
  sendOfferSms,
  UncertainSmsError,
} from "./offerDelivery";
import { sendPushNotification } from "./pushService";
import { offersEnabled } from "./offerAvailability";
import { messagingBlocked } from "./safety";
import { formatLocalTime } from "../../shared/utils/timezone";
import {
  balanceDueWords,
  balanceReminderPush,
} from "../../shared/cardTotalWords";
import {
  DEFAULT_REMINDER_HOUR,
  dueOnLocalMorning,
  localParts,
  reminderHourOf,
} from "./reminderClock";

export interface BalanceReminderResult {
  bookingId: number;
  clientId: string;
  remainingBalanceCents: number;
  sent: boolean;
  channels: string[];
  error?: string;
}

/** reminderSent while a run is sending: claimed, not yet sent. */
export const REMINDER_SENDING = 2;
/** The latest a sitting can start and still be on today's date somewhere: a day ahead. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** After nothing got through, wait this long before trying the same sitting again. */
export const BALANCE_RETRY_MS = 60 * 60 * 1000;
/** A sitting that starts before the artist's hour gets the link this many hours before it starts. */
export const BALANCE_LEAD_HOURS = 2;

const mysql = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const instant = (value: string) =>
  new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z"
  );
const changed = (result: unknown) =>
  Number(
    (Array.isArray(result) ? result[0] : (result as any))?.affectedRows ?? 0
  );

/**
 * The reminder wording, shared by every channel. By card the amount is the full charge, booking fee
 * included; an artist who takes no card payments is owed the balance itself.
 */
export function balanceReminderMessage(opts: {
  clientName?: string | null;
  artistName: string;
  when: string;
  remainingCents: number;
  byCard: boolean;
  link: string;
}) {
  const hi = opts.clientName ? `Hi ${opts.clientName.split(" ")[0]}, ` : "";
  const due = balanceDueWords(opts.remainingCents, opts.byCard);
  return {
    subject: `Your sitting with ${opts.artistName} is today`,
    short: `${hi}your sitting with ${opts.artistName} is ${opts.when}. ${due} ${opts.byCard ? "Pay securely" : "See how to pay"}: ${opts.link}`,
    body: `${hi}your sitting with ${opts.artistName} is ${opts.when}.\n\n${due} ${opts.byCard ? "You can pay it securely here before or at your sitting" : "See how to pay here"}:\n${opts.link}\n\nIf you've already arranged payment with ${opts.artistName}, you can ignore this message.`,
  };
}

/**
 * The local hour a sitting's balance link goes out from: the artist's hour, or for a sitting that
 * starts too soon after it, two hours before the start but not before 7 am (so moving the hour later
 * never drops the link for early sittings, and never sends one earlier than today's 7 am).
 */
export function balanceReminderHour(
  start: Date,
  timeZone: string | null | undefined,
  reminderHour: unknown
): number {
  const chosen = reminderHourOf(reminderHour);
  const startHour = localParts(start, timeZone).hour;
  return Math.min(
    chosen,
    Math.max(DEFAULT_REMINDER_HOUR, startHour - BALANCE_LEAD_HOURS)
  );
}

/** True when a sitting's balance link is due at `now`: its local date is today and its hour is reached. */
export function balanceReminderDue(
  now: Date,
  startTime: string,
  timeZone: string | null | undefined,
  reminderHour: unknown
) {
  const start = instant(startTime);
  if (!Number.isFinite(+start)) return false;
  return dueOnLocalMorning(
    now,
    start,
    timeZone,
    balanceReminderHour(start, timeZone, reminderHour),
    0
  );
}

/**
 * Reminds each client whose sitting is today, on the sitting's clock, and still has a balance owing.
 * Safe to run every few minutes and from more than one server: every send is behind a claim.
 */
export async function sendMorningBalanceReminders(
  now: Date = new Date()
): Promise<BalanceReminderResult[]> {
  const db = await getDb();
  if (!db) {
    console.error("[BalanceReminder] Database connection failed");
    return [];
  }
  const candidates = await db
    .select({
      id: appointments.id,
      clientId: appointments.clientId,
      artistId: appointments.artistId,
      startTime: appointments.startTime,
      timeZone: appointments.timeZone,
      remainingBalanceCents: appointments.remainingBalanceCents,
      reminderHour: artistSettings.reminderHour,
      businessName: artistSettings.businessName,
      stripeConnectAccountId: artistSettings.stripeConnectAccountId,
    })
    .from(appointments)
    .leftJoin(artistSettings, eq(artistSettings.userId, appointments.artistId))
    .where(
      and(
        eq(appointments.paymentStatus, "deposit_paid"),
        eq(appointments.status, "confirmed"),
        gte(appointments.startTime, mysql(now)),
        lt(appointments.startTime, mysql(new Date(+now + WINDOW_MS))),
        gt(appointments.remainingBalanceCents, 0),
        or(isNull(appointments.reminderSent), eq(appointments.reminderSent, 0)),
        // a try that reached nobody waits an hour, whichever instance made it
        or(
          isNull(appointments.balanceReminderRetryAt),
          lte(appointments.balanceReminderRetryAt, mysql(now))
        ),
        // the artist's switch; no settings row (or no value) is the default, on
        or(
          isNull(artistSettings.sendAutomatedReminders),
          eq(artistSettings.sendAutomatedReminders, 1)
        )
      )
    )
    .orderBy(asc(appointments.startTime));
  const due = candidates.filter(booking =>
    balanceReminderDue(
      now,
      booking.startTime,
      booking.timeZone,
      booking.reminderHour
    )
  );
  if (!due.length) return [];

  const appUrl = (
    process.env.APP_URL ||
    process.env.VITE_APP_URL ||
    "https://www.tattoi.app"
  ).replace(/\/$/, "");
  const results: BalanceReminderResult[] = [];

  for (const booking of due) {
    const base = {
      bookingId: booking.id,
      clientId: booking.clientId,
      remainingBalanceCents: booking.remainingBalanceCents || 0,
    };
    // The claim: only one run gets 1 row back, and only while the sitting is as it was read.
    let claimed = false;
    try {
      // The reminder goes out for the artist, so a block on either side stops it, like every other
      // alert between them. Nothing is claimed: unblocking today still sends it.
      if (await messagingBlocked(db, booking.artistId, booking.clientId))
        continue;
      claimed =
        changed(
          await db
            .update(appointments)
            .set({ reminderSent: REMINDER_SENDING })
            .where(
              and(
                eq(appointments.id, booking.id),
                or(
                  isNull(appointments.reminderSent),
                  eq(appointments.reminderSent, 0)
                ),
                eq(appointments.status, "confirmed"),
                eq(appointments.paymentStatus, "deposit_paid"),
                eq(appointments.startTime, booking.startTime),
                gt(appointments.remainingBalanceCents, 0),
                or(
                  isNull(appointments.balanceReminderRetryAt),
                  lte(appointments.balanceReminderRetryAt, mysql(now))
                )
              )
            )
        ) === 1;
    } catch (error) {
      results.push({
        ...base,
        sent: false,
        channels: [],
        error: error instanceof Error ? error.message : "failed",
      });
      continue;
    }
    if (!claimed) continue; // another run has it, or it changed since it was read

    const channels: string[] = [];
    const failures: string[] = [];
    /** A text went to the provider and its delivery is unknown: never resent automatically. */
    let uncertain = false;
    /** Nothing was tried because the sitting is no longer what was claimed: no retry wait. */
    let abandoned = false;
    let remaining = base.remainingBalanceCents;
    try {
      // The row as it is now, after the claim. A move between the claim and here puts reminderSent back
      // to 0 and changes the start: the link must not go out for a time the sitting no longer has. A
      // payment a moment ago changes what is owed.
      const [fresh] = await db
        .select({
          reminderSent: appointments.reminderSent,
          remainingBalanceCents: appointments.remainingBalanceCents,
          startTime: appointments.startTime,
        })
        .from(appointments)
        .where(eq(appointments.id, booking.id))
        .limit(1);
      if (
        !fresh ||
        Number(fresh.reminderSent) !== REMINDER_SENDING ||
        fresh.startTime !== booking.startTime
      ) {
        abandoned = true;
        throw new Error("The sitting changed after it was claimed.");
      }
      remaining = fresh.remainingBalanceCents ?? remaining;
      if (!(remaining > 0)) {
        abandoned = true;
        throw new Error("Nothing is owing any more.");
      }
      const [client, artist, methods] = await Promise.all([
        db.query.users.findFirst({ where: eq(users.id, booking.clientId) }),
        db.query.users.findFirst({ where: eq(users.id, booking.artistId) }),
        db.query.paymentMethodSettings.findFirst({
          where: eq(paymentMethodSettings.artistId, booking.artistId),
        }),
      ]);
      if (!client) throw new Error("Client not found.");
      // card is offered on the balance page as funnel.getBalanceInfo and the page decide it, and only
      // an artist with a Stripe account can be paid by it
      const byCard =
        !!booking.stripeConnectAccountId &&
        (offersEnabled() || methods?.stripeEnabled === 1);
      // a sitting moved to a new time is a new reminder, not a repeat of the old one
      const dedupeKey = `balance-reminder-${booking.id}-${booking.startTime.replace(/\D/g, "")}`;
      const link = `${appUrl}/balance/${booking.id}?token=${createBalanceToken(booking.id)}`;
      const message = balanceReminderMessage({
        clientName: client.name,
        artistName: booking.businessName || artist?.name || "your artist",
        // the time that was claimed, which the check above found unchanged
        when: `today at ${formatLocalTime(
          instant(booking.startTime).toISOString(),
          booking.timeZone,
          "h:mm a"
        )}`,
        remainingCents: remaining,
        byCard,
        link,
      });

      // Each channel is independent: one failing must not stop the others.
      const attempt = async (name: string, send: () => Promise<unknown>) => {
        try {
          await send();
          channels.push(name);
        } catch (e) {
          // the provider may have delivered it: treat it as sent, so it is never repeated
          if (e instanceof UncertainSmsError) uncertain = true;
          failures.push(
            `${name}: ${e instanceof Error ? e.message : "failed"}`
          );
        }
      };
      if (client.email && process.env.RESEND_API_KEY && process.env.EMAIL_FROM)
        await attempt("email", () =>
          sendEmail(
            { to: client.email!, subject: message.subject, body: message.body },
            dedupeKey
          )
        );
      if (client.phone && deliveryAvailability().smsAvailable)
        await attempt("sms", () => sendOfferSms(client.phone!, message.short));
      await attempt("push", async () => {
        const push = await sendPushNotification(client.id, {
          title: message.subject,
          body: balanceReminderPush(remaining, byCard),
          url: link,
          dedupeKey,
          // it says "today", so a phone that is off until later must not get it after the sitting
          ttlSeconds: Math.max(
            3600,
            Math.round((+instant(booking.startTime) - +now) / 1000)
          ),
        });
        if (!push.success) throw new Error("no device registered");
      });
    } catch (error) {
      failures.push(error instanceof Error ? error.message : "failed");
    }

    // Settle the claim: 1 once anything got through or may have, else back to 0 for a try an hour on
    // (no wait when the sitting changed under the claim). Only a row still at 2 changes, so a move that
    // reset it to 0 meanwhile is kept.
    const done = channels.length > 0 || uncertain;
    try {
      await db
        .update(appointments)
        .set(
          done
            ? { reminderSent: 1, balanceReminderRetryAt: null }
            : {
                reminderSent: 0,
                ...(abandoned
                  ? {}
                  : {
                      balanceReminderRetryAt: mysql(
                        new Date(+now + BALANCE_RETRY_MS)
                      ),
                    }),
              }
        )
        .where(
          and(
            eq(appointments.id, booking.id),
            eq(appointments.reminderSent, REMINDER_SENDING)
          )
        );
    } catch (error) {
      // the row stays at 2: never sent again, which is the safe way to be wrong
      console.error(
        `[BalanceReminder] Booking ${booking.id}: could not record the reminder`,
        error
      );
    }
    // Never log recipients, links or message bodies.
    console.log(
      `[BalanceReminder] Booking ${booking.id}: ${
        channels.length
          ? "sent via " + channels.join(", ")
          : uncertain
            ? "text delivery unknown, not resent"
            : "not sent"
      }`
    );
    results.push({
      ...base,
      remainingBalanceCents: remaining,
      sent: channels.length > 0,
      channels,
      ...(channels.length
        ? {}
        : { error: failures.join("; ") || "No way to reach this client." }),
    });
  }
  if (results.length)
    console.log(
      `[BalanceReminder] Processed ${results.length} bookings, ${results.filter(r => r.sent).length} reminders sent`
    );
  return results;
}
