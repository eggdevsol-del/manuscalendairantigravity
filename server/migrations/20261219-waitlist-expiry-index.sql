-- Apply before deploying offer expiry. Adds one index.
-- The scheduler's expiry step finds offers whose time to answer has passed by (status, expiresAt).
ALTER TABLE waitlist_entries
  ADD INDEX waitlist_status_expires (status, expiresAt);
