/**
 * Scheduled work: one tick every five minutes runs the registered steps.
 *
 * Each step says how often it runs (everyMinutes) and does its own claiming in the database (a row
 * lock with SKIP LOCKED, a conditional UPDATE checked by affectedRows, or an INSERT IGNORE on a unique
 * key), so two server instances or a restart never do the same work twice. Each step runs in its own
 * try/catch: one failing never stops the others. A tick that is still running when the next is due is
 * not overlapped.
 *
 * To add a step, export a SchedulerStep from its own file and add it to STEPS.
 *
 * The balance reminder claims each sitting in the database (appointments.reminderSent) and goes out
 * from each artist's reminder hour on the sitting's own clock, so it runs on every tick like the rest.
 */
import { sendMorningBalanceReminders } from "./balanceReminder";
import { expireLapsedPaymentRequests } from "./paymentRequestClose";
import { lapseQuotes, nudgeQuotes } from "./quoteLapse";
import { releaseBookNowHolds } from "./bookNowHolds";
import { expireOffersStep } from "./offerExpiry";
import { expireMoveRequestsStep } from "./moveRequestExpiry";
import { aftercareCheckInsStep, formsDayBeforeStep } from "./reminderJobs";
import { pollSupplierTracking } from "./supplierFulfilment";
import { shopifyStockSyncStep } from "./shopifyStockSync";
import { outboxCleanupStep } from "./outboxCleanup";

export type SchedulerStep = {
  /** For the log. Unique. */
  name: string;
  /** Runs at most this often. A multiple of five is exact; anything less runs every tick. */
  everyMinutes: number;
  run: (now: Date) => Promise<unknown>;
};

/** One tick every five minutes. */
export const TICK_MS = 5 * 60 * 1000;

/**
 * Morning balance links. Every tick: the service sends only what is due (the sitting's date has come on
 * its own clock and the artist's hour is reached) and claims each sitting before sending it.
 */
export const balanceReminderStep: SchedulerStep = {
  name: "balance reminders",
  everyMinutes: 5,
  run: now => sendMorningBalanceReminders(now),
};

export const lapseQuotesStep: SchedulerStep = {
  name: "lapse quotes",
  everyMinutes: 5,
  run: now => lapseQuotes(now),
};

export const nudgeQuotesStep: SchedulerStep = {
  name: "nudge quotes",
  everyMinutes: 5,
  run: now => nudgeQuotes(now),
};

/** Book-now holds that ended without a payment: checkout cancelled, then the time let go. */
export const bookNowHoldsStep: SchedulerStep = {
  name: "release book-now holds",
  everyMinutes: 5,
  run: now => releaseBookNowHolds(now),
};

export const paymentLinksStep: SchedulerStep = {
  name: "close lapsed payment links",
  everyMinutes: 60,
  run: now => expireLapsedPaymentRequests(now),
};

/**
 * Supplier order tracking, read from each supplier's own store (Shopify draft orders). Polled because
 * merchants connect with an Admin API token only. Claims each order in the database before reading it.
 */
export const supplierTrackingStep: SchedulerStep = {
  name: "supplier order tracking",
  everyMinutes: 60,
  run: now => pollSupplierTracking(now),
};

/** Every step the tick runs, in order. */
export const STEPS: SchedulerStep[] = [
  balanceReminderStep,
  lapseQuotesStep,
  nudgeQuotesStep,
  bookNowHoldsStep,
  paymentLinksStep,
  expireOffersStep,
  expireMoveRequestsStep,
  formsDayBeforeStep,
  aftercareCheckInsStep,
  supplierTrackingStep,
  shopifyStockSyncStep,
  outboxCleanupStep,
];

/** When each step last started, by name. */
const lastStarted = new Map<string, number>();
let ticking = false;
let schedulerStarted = false;

/** A little slack so a step every 60 minutes is not pushed to 65 by timer drift. */
const SLACK_MS = 30 * 1000;

const due = (step: SchedulerStep, now: Date) => {
  const last = lastStarted.get(step.name);
  return (
    last === undefined ||
    +now - last >= Math.max(0, step.everyMinutes * 60000 - SLACK_MS)
  );
};

/**
 * Runs every step that is due, one after another, each in its own try/catch. Returns what each step
 * did ("ran", "failed" or "not due"); a tick already running makes this one return at once.
 */
export async function runTick(
  now: Date = new Date(),
  steps: readonly SchedulerStep[] = STEPS
): Promise<Record<string, "ran" | "failed" | "not due"> | null> {
  if (ticking) return null;
  ticking = true;
  const report: Record<string, "ran" | "failed" | "not due"> = {};
  try {
    for (const step of steps) {
      if (!due(step, now)) {
        report[step.name] = "not due";
        continue;
      }
      lastStarted.set(step.name, +now);
      try {
        await step.run(now);
        report[step.name] = "ran";
      } catch (error) {
        report[step.name] = "failed";
        console.error(`[Scheduler] ${step.name} failed:`, error);
      }
    }
  } finally {
    ticking = false;
  }
  return report;
}

/** Forgets every step's last run. For tests. */
export function resetScheduler() {
  lastStarted.clear();
  ticking = false;
}

/**
 * Start all scheduled tasks. Called once from server startup.
 * Idempotent — safe to call multiple times.
 */
export function startScheduledTasks() {
  if (schedulerStarted) return;
  schedulerStarted = true;

  console.log(
    `[Scheduler] Started: ${STEPS.map(s => s.name).join(", ")} every ${TICK_MS / 60000} minutes. ` +
      `Morning reminders go out from each artist's reminder hour, on each sitting's own clock.`
  );
  if (process.env.BALANCE_REMINDER_HOUR)
    console.log(
      "[Scheduler] BALANCE_REMINDER_HOUR is set but no longer read: each artist's reminder hour is used."
    );

  // Run at once (in case the server restarted after a scheduled time), then on every tick
  void runTick();
  const timer = setInterval(() => void runTick(), TICK_MS);
  timer.unref?.();
}

/**
 * Manual trigger for balance reminders (e.g., from admin API or testing).
 */
export async function triggerBalanceReminders() {
  return sendMorningBalanceReminders();
}
