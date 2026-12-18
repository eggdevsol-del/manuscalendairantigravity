/* Automatic reminders the artist turns on in Settings, Reminders. Both are off until they do.

   remindFormsDayBefore (artistSettings.remindForms = 1): the day before a confirmed sitting, on the
   sitting's clock, from the artist's reminderHour until 21:00, a client with forms still to sign gets one
   line in the thread and a push that opens the forms. It is claimed with the column the artist's own
   "Remind them" (forms.remind) stamps, formsRemindedAt, under the sitting's row lock, so the two never
   double up: a sitting the artist already reminded in the two days before it is not reminded again,
   and the job's reminder shows on the artist's button the same way. An older stamp (a reminder for a
   date the sitting has since moved from, or one weeks ago) does not count, so a moved sitting is
   reminded the day before its new date.

   sendAftercareCheckIns (artistSettings.remindAftercare = 1): as each phase of a completed sitting's
   aftercare plan begins, the client gets a push "Day N: <phase>" that opens the aftercare plan. Days
   are counted as the plan the client opens counts them (shared/healingDay.ts, which
   aftercare.getForBooking also uses: day 1 is the sitting's own date on its clock, day 2 starts at the
   next local midnight), so the push and the sheet agree. A phase is sent on the day it begins, or
   the day after when the job could not send it then; turning the switch on never sends a note for a
   phase already under way. Sent between the reminder hour and 21:00 on the sitting's clock, never
   overnight. Each send is claimed with INSERT IGNORE into aftercare_reminders (unique on sitting and
   phase) in the same transaction as the push, under the sitting's row lock with the switch and the
   sitting read again, so a phase is sent once whatever runs the job. A sitting with no template of
   its own uses the artist's default, as the plan does, and an artist with no template at all uses the
   standard plan (STANDARD_PLAN_PHASES, template 0, phase ids -1 to -5), which is the plan the client
   is shown in that case. The client's reply reaches the artist in the
   thread.

   Both jobs page through every candidate by id, so none is crowded out however many there are.
   A blocked pair gets nothing (queuePush checks it; the forms job checks before it writes a line).
   Both are registered in scheduler.ts STEPS. */
import {
  and,
  asc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import * as s from "../../drizzle/schema";
import {
  healingDay as healingDayOf,
  STANDARD_PLAN_DAYS,
  STANDARD_PLAN_PHASES,
} from "../../shared/healingDay";
import { getDb, withDatabaseTransaction } from "./core";
import { formatWhen, postSystemMessage, queuePush, toInstant } from "./notify";
import {
  addDays,
  beforeEvening,
  dueOnLocalMorning,
  localParts,
  REMINDER_LAST_HOUR,
  reminderHourOf,
  startOfLocalDate,
} from "./reminderClock";
import { messagingBlocked } from "./safety";
import type { SchedulerStep } from "./scheduler";

/**
 * The most sittings one read of a job takes. Each job pages through all of its candidates by id, so
 * this only bounds one read, never which sittings are seen.
 */
export const REMINDER_BATCH = 500;
/** Aftercare check-ins are not sent at or after this local hour, so nobody is woken by one. */
export const AFTERCARE_LAST_HOUR = REMINDER_LAST_HOUR;
/** The longest aftercare plan the job looks back over. */
export const AFTERCARE_MAX_DAYS = 366;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A phase not sent on the day it began may still go the day after, and no later. */
export const AFTERCARE_GRACE_DAYS = 1;
/** A Date as the database's UTC "YYYY-MM-DD HH:mm:ss". */
const stamp = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
const changed = (result: unknown) =>
  Number(
    (Array.isArray(result) ? result[0] : (result as any))?.affectedRows ?? 0
  );
const formsWord = (count: number) =>
  `${count} ${count === 1 ? "form" : "forms"}`;

type JobResult = { sent: number; skipped: number; failed: number };
type JobOptions = { pageSize?: number };

/**
 * Reads a job's candidates a page at a time, in id order, and hands each page over before reading the
 * next, until a short page says there are no more.
 */
async function eachPage<T extends { id: number }>(
  pageSize: number,
  read: (afterId: number, limit: number) => Promise<T[]>,
  work: (page: T[]) => Promise<void>
) {
  let afterId = 0;
  for (;;) {
    const page = await read(afterId, pageSize);
    if (page.length) await work(page);
    if (page.length < pageSize) return;
    afterId = page[page.length - 1].id;
  }
}

/* ------------------------------------------------------------- forms, the day before */

/**
 * The instant from which a forms reminder counts for a sitting: the start of the day two days before
 * it, on its clock. A reminder from then on (the artist's own, or this job's) covers the sitting; an
 * older one was for another date or long ago, and does not.
 */
export function formsReminderWindowStart(
  start: Date,
  timeZone: string | null | undefined
): Date {
  return startOfLocalDate(
    addDays(localParts(start, timeZone).date, -2),
    timeZone
  );
}

/** True when a stamped formsRemindedAt already covers this sitting's day-before reminder. */
export function formsReminderCovered(
  remindedAt: string | null | undefined,
  start: Date,
  timeZone: string | null | undefined
): boolean {
  if (!remindedAt) return false;
  return +toInstant(remindedAt) >= +formsReminderWindowStart(start, timeZone);
}

/**
 * True when the day-before reminder may go out now: tomorrow on the sitting's clock, from the artist's
 * hour and before the evening stop.
 */
function formsReminderDue(
  now: Date,
  start: Date,
  timeZone: string | null | undefined,
  hour: number
) {
  return (
    dueOnLocalMorning(now, start, timeZone, hour, 1) &&
    beforeEvening(now, timeZone, hour)
  );
}

/** Reminds clients with unsigned forms the day before their sitting. */
export async function remindFormsDayBefore(
  now: Date = new Date(),
  { pageSize = REMINDER_BATCH }: JobOptions = {}
): Promise<JobResult> {
  const result: JobResult = { sent: 0, skipped: 0, failed: 0 };
  const database = await getDb();
  if (!database) return result;
  type Candidate = {
    id: number;
    startTime: string;
    timeZone: string;
    formsRemindedAt: string | null;
    reminderHour: number | null;
  };
  const read = (afterId: number, limit: number): Promise<Candidate[]> =>
    database
      .select({
        id: s.appointments.id,
        startTime: s.appointments.startTime,
        timeZone: s.appointments.timeZone,
        formsRemindedAt: s.appointments.formsRemindedAt,
        reminderHour: s.artistSettings.reminderHour,
      })
      .from(s.appointments)
      .innerJoin(
        s.artistSettings,
        eq(s.artistSettings.userId, s.appointments.artistId)
      )
      .where(
        and(
          gt(s.appointments.id, afterId),
          eq(s.artistSettings.remindForms, 1),
          eq(s.appointments.status, "confirmed"),
          // a stamp in the last 20 hours always covers the sitting; an older one is judged below
          or(
            isNull(s.appointments.formsRemindedAt),
            lt(
              s.appointments.formsRemindedAt,
              stamp(new Date(+now - 20 * HOUR))
            )
          ),
          // "tomorrow" on any clock ends within two days of now
          gt(s.appointments.startTime, stamp(now)),
          lt(s.appointments.startTime, stamp(new Date(+now + 48 * HOUR))),
          exists(
            database
              .select({ one: sql`1` })
              .from(s.consentForms)
              .where(
                and(
                  eq(s.consentForms.appointmentId, s.appointments.id),
                  eq(s.consentForms.clientId, s.appointments.clientId),
                  eq(s.consentForms.status, "pending")
                )
              )
          )
        )
      )
      .orderBy(asc(s.appointments.id))
      .limit(limit);

  await eachPage(pageSize, read, async page => {
    for (const row of page) await remindCandidate(row);
  });
  return result;

  async function remindCandidate(row: Candidate) {
    const start = toInstant(row.startTime);
    if (
      !formsReminderDue(
        now,
        start,
        row.timeZone,
        reminderHourOf(row.reminderHour)
      ) ||
      formsReminderCovered(row.formsRemindedAt, start, row.timeZone)
    )
      return;
    try {
      const outcome = await withDatabaseTransaction(tx =>
        remindOneSitting(tx, row.id, now)
      );
      if (outcome === "sent") result.sent++;
      else result.skipped++;
    } catch (error) {
      result.failed++;
      console.error(
        `[reminders] Could not send the forms reminder for sitting ${row.id}; trying again next run`,
        error
      );
    }
  }
}

type Tx = Parameters<Parameters<typeof withDatabaseTransaction>[0]>[0];

/**
 * One sitting's day-before forms reminder, under its row lock (the lock forms.remind takes): every
 * condition is read again here, the stamp is conditional, and the line and push are written in the
 * same transaction, so they exist only if the stamp does.
 */
async function remindOneSitting(
  tx: Tx,
  appointmentId: number,
  now: Date
): Promise<"sent" | "skipped"> {
  const [sitting] = await tx
    .select({
      id: s.appointments.id,
      artistId: s.appointments.artistId,
      clientId: s.appointments.clientId,
      conversationId: s.appointments.conversationId,
      status: s.appointments.status,
      startTime: s.appointments.startTime,
      timeZone: s.appointments.timeZone,
      formsRemindedAt: s.appointments.formsRemindedAt,
    })
    .from(s.appointments)
    .where(eq(s.appointments.id, appointmentId))
    .for("update");
  if (!sitting || sitting.status !== "confirmed") return "skipped";
  const start = toInstant(sitting.startTime);
  // a reminder in the two days before this sitting's date covers it; an older one does not
  if (formsReminderCovered(sitting.formsRemindedAt, start, sitting.timeZone))
    return "skipped";
  const [settings] = await tx
    .select({
      remindForms: s.artistSettings.remindForms,
      reminderHour: s.artistSettings.reminderHour,
    })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, sitting.artistId))
    .limit(1);
  // the artist may have turned it off, or the sitting moved, since the list was read
  if (Number(settings?.remindForms) !== 1) return "skipped";
  if (
    !formsReminderDue(
      now,
      start,
      sitting.timeZone,
      reminderHourOf(settings?.reminderHour)
    )
  )
    return "skipped";
  const pending = await tx
    .select({ id: s.consentForms.id })
    .from(s.consentForms)
    .where(
      and(
        eq(s.consentForms.appointmentId, sitting.id),
        eq(s.consentForms.clientId, sitting.clientId),
        eq(s.consentForms.status, "pending")
      )
    );
  if (!pending.length) return "skipped";
  if (await messagingBlocked(tx, sitting.artistId, sitting.clientId))
    return "skipped";
  const claim = await tx
    .update(s.appointments)
    .set({ formsRemindedAt: stamp(now) })
    .where(
      and(
        eq(s.appointments.id, sitting.id),
        or(
          isNull(s.appointments.formsRemindedAt),
          lt(
            s.appointments.formsRemindedAt,
            stamp(formsReminderWindowStart(start, sitting.timeZone))
          )
        )
      )
    );
  if (changed(claim) !== 1) return "skipped";

  const count = formsWord(pending.length);
  // the sitting's own clock, which is the one the client books by
  const when = formatWhen(start, sitting.timeZone, "dayTime");
  if (sitting.conversationId)
    await postSystemMessage(tx, {
      conversationId: sitting.conversationId,
      senderId: sitting.artistId,
      text: `Day-before reminder sent: ${count} to sign before the sitting on ${when}.`,
      metadata: {
        type: "forms_reminder",
        appointmentId: sitting.id,
        pendingForms: pending.length,
        automatic: true,
      },
    });
  await queuePush(tx, {
    toUserId: sitting.clientId,
    fromUserId: sitting.artistId,
    title: "Forms to sign",
    body: `You have ${count} to sign before your sitting tomorrow at ${formatWhen(start, sitting.timeZone, "time")}.`,
    url: sitting.conversationId
      ? `/projects/${sitting.conversationId}?session=${sitting.id}&action=forms`
      : "/home?action=forms",
    data: {
      type: "forms_reminder",
      appointmentId: sitting.id,
      ...(sitting.conversationId
        ? { conversationId: sitting.conversationId }
        : {}),
    },
  });
  return "sent";
}

/* ------------------------------------------------------------- aftercare check-ins */

type Phase = {
  id: number;
  templateId: number;
  fromDay: number;
  toDay: number;
  label: string;
  instruction: string;
};

/**
 * The healing day a sitting is on at `now`, counted as the aftercare plan the client opens counts it
 * (aftercare.getForBooking, through shared/healingDay.ts): day 1 is the sitting's own date on its
 * clock, and each local midnight starts the next day.
 */
export function healingDay(
  now: Date,
  completedAt: Date,
  timeZone?: string | null
): number {
  return healingDayOf({ completedAt, timeZone }, 0, now)?.day ?? 0;
}

/**
 * The healing day a sitting is on and the phase of its plan due for a check-in now, or null. A phase is
 * due on the day it begins, or the day after when it could not be sent then (the job was down, or the
 * day began overnight); never later, so turning check-ins on does not send a note for a phase already
 * under way. Only from the reminder hour until 21:00 on the sitting's clock.
 */
export function aftercarePhaseDue(
  now: Date,
  completedAt: Date,
  timeZone: string | null | undefined,
  reminderHour: number,
  phases: readonly Phase[]
): { day: number; phase: Phase } | null {
  if (!Number.isFinite(+completedAt) || +completedAt > +now) return null;
  const today = localParts(now, timeZone);
  if (today.hour < reminderHour || !beforeEvening(now, timeZone, reminderHour))
    return null;
  const day = healingDay(now, completedAt, timeZone);
  if (day < 1) return null;
  // the phase that began today, or yesterday; when two qualify, the one that began most recently
  const current = phases
    .filter(
      p =>
        p.fromDay <= day &&
        day <= p.toDay &&
        day <= p.fromDay + AFTERCARE_GRACE_DAYS
    )
    .sort((a, b) => b.fromDay - a.fromDay || b.id - a.id)[0];
  return current ? { day, phase: current } : null;
}

/** The first sentence of an instruction, short enough for a lock screen. */
export function firstSentence(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = clean.match(/^.+?[.!?](?=\s|$)/);
  const sentence = match ? match[0] : clean;
  return sentence.length > max
    ? sentence.slice(0, max - 1).trimEnd() + "\u2026"
    : sentence;
}

/**
 * The template a sitting's plan follows, as aftercare.getForBooking picks it: the one saved on the
 * sitting if it still exists, else the artist's default.
 */
const planTemplateId = sql`COALESCE(
  (SELECT t.id FROM aftercareTemplates t WHERE t.id = ${s.appointments.aftercareTemplateId}),
  (SELECT t.id FROM aftercareTemplates t WHERE t.artistId = ${s.appointments.artistId} AND t.isDefault = 1 ORDER BY t.id LIMIT 1)
)`;

/** Sends each completed sitting's aftercare phases once, as each begins. */
export async function sendAftercareCheckIns(
  now: Date = new Date(),
  { pageSize = REMINDER_BATCH }: JobOptions = {}
): Promise<JobResult> {
  const result: JobResult = { sent: 0, skipped: 0, failed: 0 };
  const database = await getDb();
  if (!database) return result;
  type Candidate = {
    id: number;
    artistId: string;
    clientId: string;
    conversationId: number | null;
    timeZone: string;
    completedAt: string | null;
    templateId: number | null;
    reminderHour: number | null;
  };
  const read = (afterId: number, limit: number): Promise<Candidate[]> =>
    database
      .select({
        id: s.appointments.id,
        artistId: s.appointments.artistId,
        clientId: s.appointments.clientId,
        conversationId: s.appointments.conversationId,
        timeZone: s.appointments.timeZone,
        completedAt: s.appointments.completedAt,
        templateId: s.aftercareTemplates.id,
        reminderHour: s.artistSettings.reminderHour,
      })
      .from(s.appointments)
      .innerJoin(
        s.artistSettings,
        eq(s.artistSettings.userId, s.appointments.artistId)
      )
      // a left join: an artist with no template at all follows the standard plan
      .leftJoin(
        s.aftercareTemplates,
        sql`${s.aftercareTemplates.id} = ${planTemplateId}`
      )
      .where(
        and(
          gt(s.appointments.id, afterId),
          eq(s.artistSettings.remindAftercare, 1),
          eq(s.appointments.status, "completed"),
          isNotNull(s.appointments.completedAt),
          gte(
            s.appointments.completedAt,
            stamp(new Date(+now - AFTERCARE_MAX_DAYS * DAY))
          ),
          // still inside its plan (a day of slack)
          sql`${s.appointments.completedAt} >= CAST(${stamp(now)} AS DATETIME) - INTERVAL (COALESCE(${s.aftercareTemplates.totalDays}, ${STANDARD_PLAN_DAYS}) + 1) DAY`
        )
      )
      .orderBy(asc(s.appointments.id))
      .limit(limit);

  /** Each template's phases, read once per run. Template 0 is the standard plan, never stored. */
  const phasesOf = new Map<number, Phase[]>([[0, [...STANDARD_PLAN_PHASES]]]);

  await eachPage(pageSize, read, async sittings => {
    const missing = Array.from(
      new Set(
        sittings
          .map(x => x.templateId)
          .filter((x): x is number => !!x && !phasesOf.has(x))
      )
    );
    if (missing.length) {
      const rows: Phase[] = await database
        .select({
          id: s.aftercarePhases.id,
          templateId: s.aftercarePhases.templateId,
          fromDay: s.aftercarePhases.fromDay,
          toDay: s.aftercarePhases.toDay,
          label: s.aftercarePhases.label,
          instruction: s.aftercarePhases.instruction,
        })
        .from(s.aftercarePhases)
        .where(inArray(s.aftercarePhases.templateId, missing));
      for (const id of missing)
        phasesOf.set(
          id,
          rows.filter(p => p.templateId === id)
        );
    }
    const sent: { appointmentId: number; phaseId: number }[] = await database
      .select({
        appointmentId: s.aftercareReminders.appointmentId,
        phaseId: s.aftercareReminders.phaseId,
      })
      .from(s.aftercareReminders)
      .where(
        inArray(
          s.aftercareReminders.appointmentId,
          sittings.map(x => x.id)
        )
      );
    const already = new Set(sent.map(x => `${x.appointmentId}:${x.phaseId}`));
    for (const sitting of sittings) {
      if (!sitting.completedAt) continue;
      const due = aftercarePhaseDue(
        now,
        toInstant(sitting.completedAt),
        sitting.timeZone,
        reminderHourOf(sitting.reminderHour),
        phasesOf.get(sitting.templateId ?? 0) ?? []
      );
      if (!due || already.has(`${sitting.id}:${due.phase.id}`)) continue;
      try {
        const queued = await withDatabaseTransaction(tx =>
          checkInOneSitting(tx, sitting, due, now)
        );
        if (queued) result.sent++;
        else result.skipped++;
      } catch (error) {
        result.failed++;
        console.error(
          `[reminders] Could not send the aftercare check-in for sitting ${sitting.id}; trying again next run`,
          error
        );
      }
    }
  });
  return result;
}

/**
 * One aftercare check-in, under the sitting's row lock: the sitting must still be completed at the
 * same moment and the artist's switch still on (either may have changed since the list was read),
 * then the unique key claims the phase and the push is queued in the same transaction.
 */
async function checkInOneSitting(
  tx: Tx,
  sitting: {
    id: number;
    artistId: string;
    clientId: string;
    conversationId: number | null;
    completedAt: string | null;
  },
  due: { day: number; phase: Phase },
  now: Date
): Promise<boolean> {
  const [current] = await tx
    .select({
      status: s.appointments.status,
      completedAt: s.appointments.completedAt,
    })
    .from(s.appointments)
    .where(eq(s.appointments.id, sitting.id))
    .for("update");
  if (
    !current ||
    current.status !== "completed" ||
    current.completedAt !== sitting.completedAt
  )
    return false;
  const [settings] = await tx
    .select({ remindAftercare: s.artistSettings.remindAftercare })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, sitting.artistId))
    .limit(1);
  if (Number(settings?.remindAftercare) !== 1) return false;
  const claim = await tx
    .insert(s.aftercareReminders)
    .ignore()
    .values({
      appointmentId: sitting.id,
      phaseId: due.phase.id,
      sentAt: stamp(now),
    });
  if (changed(claim) !== 1) return false; // another run sent it
  return queuePush(tx, {
    toUserId: sitting.clientId,
    fromUserId: sitting.artistId,
    title: `Day ${due.day}: ${due.phase.label}`,
    body:
      firstSentence(due.phase.instruction) ||
      "Open your aftercare plan for today\u2019s care.",
    url: sitting.conversationId
      ? `/projects/${sitting.conversationId}?session=${sitting.id}&action=aftercare`
      : "/home",
    data: {
      type: "aftercare_checkin",
      appointmentId: sitting.id,
      phaseId: due.phase.id,
      day: due.day,
      ...(sitting.conversationId
        ? { conversationId: sitting.conversationId }
        : {}),
    },
  });
}

/* ------------------------------------------------------------- scheduler steps */

/** For scheduler.ts STEPS. */
export const formsDayBeforeStep: SchedulerStep = {
  name: "forms day before",
  everyMinutes: 5,
  run: now => remindFormsDayBefore(now),
};

/** For scheduler.ts STEPS. */
export const aftercareCheckInsStep: SchedulerStep = {
  name: "aftercare check-ins",
  everyMinutes: 5,
  run: now => sendAftercareCheckIns(now),
};
