-- Apply before deploying forms reminders. Adds one empty column.
-- When the client was last reminded to sign a sitting's forms (the artist's Remind them, and later
-- the day-before job), so a sitting is reminded at most once in 20 hours. No data changes.
ALTER TABLE appointments
  ADD COLUMN formsRemindedAt DATETIME NULL;
