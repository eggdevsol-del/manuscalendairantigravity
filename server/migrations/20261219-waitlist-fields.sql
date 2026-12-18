-- Apply before deploying waitlist details. Adds empty columns.
-- The service a client is waiting for, by name, and its length in minutes from the artist's services.
-- Both are NULL on existing entries; no data changes.
ALTER TABLE waitlist_entries
  ADD COLUMN serviceName VARCHAR(255) NULL,
  ADD COLUMN durationHint INT NULL;
