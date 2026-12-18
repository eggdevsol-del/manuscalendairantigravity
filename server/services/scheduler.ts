/**
 * Scheduled work: one tick every five minutes runs the registered steps.
 *
 * Each step says how often it runs (everyMinutes) and does its own claiming in the database (a row
 * lock with SKIP LOCKED, or a conditional UPDATE checked by affectedRows), so two server instances or a
 * restart never do the same work twice. Each step runs in its own try/catch: one failing never stops
 * the others. A tick that is still running when the next is due is not overlapped.
 *
 * To add a step, export a SchedulerStep from its own file and add it to STEPS.
 *
 * The balance reminder still uses its once-a-day guard in memory (UTC hour BALANCE_REMINDER_HOUR,
 * default 21 = 7 am AEST), exactly as before, until it claims its sittings in the database.
 */
import { sendMorningBalanceReminders } from "./balanceReminder";
import { expireLapsedPaymentRequests } from "./paymentRequestClose";
import { lapseQuotes, nudgeQuotes } from "./quoteLapse";
import { expireOffersStep } from "./offerExpiry";

export type SchedulerStep = {
  /** For the log. Unique. */
  name: string;
  /** Runs at most this often. A multiple of five is exact; anything less runs every tick. */
  everyMinutes: number;
  run: (now: Date) => Promise<unknown>;
};

/** One tick every five minutes. */
export const TICK_MS = 5 * 60 * 1000;

/** Target UTC hour for balance reminders (default: 21 = 7am AEST) */
const REMINDER_HOUR = parseInt(process.env.BALANCE_REMINDER_HOUR || "21", 10);
/** After a failed balance run, wait this long before trying again (the hourly retry of before). */
const BALANCE_RETRY_MS = 60 * 60 * 1000;

/** The balance reminder's once-a-day guard, as before: kept in memory. */
const balanceGuard = {
  lastRunDate: null as string | null,
  retryAt: 0,
};

/** Morning balance reminders, once a day at or after REMINDER_HOUR (UTC). */
export const balanceReminderStep: SchedulerStep = {
  name: "balance reminders",
  everyMinutes: 5,
  run: async now => {
    const today = now.toISOString().slice(0, 10); // YYYY-MM-DD
    if (now.getUTCHours() < REMINDER_HOUR) return;
    if (balanceGuard.lastRunDate === today || +now < balanceGuard.retryAt)
      return;
    balanceGuard.lastRunDate = today;
    console.log(`[Scheduler] Triggering balance reminders for ${today}...`);
    try {
      const results = await sendMorningBalanceReminders();
      console.log(
        `[Scheduler] Balance reminders complete: ${results.length} processed, ` +
          `${results.filter(r => r.sent).length} sent`
      );
    } catch (error) {
      // try again in an hour
      balanceGuard.lastRunDate = null;
      balanceGuard.retryAt = +now + BALANCE_RETRY_MS;
      throw error;
    }
  },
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

export const paymentLinksStep: SchedulerStep = {
  name: "close lapsed payment links",
  everyMinutes: 60,
  run: now => expireLapsedPaymentRequests(now),
};

/** Every step the tick runs, in order. */
export const STEPS: SchedulerStep[] = [
  balanceReminderStep,
  lapseQuotesStep,
  nudgeQuotesStep,
  paymentLinksStep,
  expireOffersStep,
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

/** Forgets every step's last run and the balance guard. For tests. */
export function resetScheduler() {
  lastStarted.clear();
  balanceGuard.lastRunDate = null;
  balanceGuard.retryAt = 0;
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
      `Balance reminders at UTC hour ${REMINDER_HOUR} (override with BALANCE_REMINDER_HOUR env var)`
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
