-- Apply before deploying the reminders release. Adds settings that default to today's behaviour and one empty table.
-- artistSettings.remindForms: 1 reminds a client the day before a sitting whose forms are unsigned; 0 (the
-- default) does not. remindAftercare: 1 sends the client a check-in as each aftercare phase begins; 0 (the
-- default) does not. reminderHour: the local hour (0-23, in the sitting's zone) the morning reminders go out
-- from; 7 keeps today's 7 am. The balance link keeps its existing switch, sendAutomatedReminders (default 1).
-- appointments.balanceReminderRetryAt: after a balance link reached nobody, the earliest it is tried again;
-- NULL (every existing row) means no wait.
-- aftercare_reminders: one row per aftercare check-in sent; the unique key makes each phase send once.
-- Old code never reads any of these, so it keeps working if this runs first.
ALTER TABLE artistSettings
  ADD COLUMN remindForms TINYINT NOT NULL DEFAULT 0,
  ADD COLUMN remindAftercare TINYINT NOT NULL DEFAULT 0,
  ADD COLUMN reminderHour TINYINT NOT NULL DEFAULT 7;
ALTER TABLE appointments
  ADD COLUMN balanceReminderRetryAt DATETIME NULL;
CREATE TABLE aftercare_reminders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  appointmentId INT NOT NULL,
  phaseId INT NOT NULL,
  sentAt DATETIME NOT NULL,
  UNIQUE KEY aftercare_reminder_once (appointmentId, phaseId)
);
