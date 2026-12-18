-- Apply before deploying last-minute slot offers. Adds columns with defaults; existing entries are waitlist entries.
-- waitlist_entries.source: 'waitlist' for someone who joined the waitlist (every existing row), 'slot_offer' for
-- a last-minute time the artist posted to a chosen audience. A slot offer that closes is cancelled, never
-- turned into a waitlist entry.
-- waitlist_entries.listEstimateCents: the usual price of a slot offer, so the discount can be shown. NULL on
-- waitlist entries; no data changes.
ALTER TABLE waitlist_entries
  ADD COLUMN source ENUM('waitlist','slot_offer') NOT NULL DEFAULT 'waitlist',
  ADD COLUMN listEstimateCents INT NULL;
