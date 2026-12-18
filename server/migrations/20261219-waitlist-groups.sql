-- Apply before deploying group waitlist offers. Adds empty columns; existing offers are single offers.
-- waitlist_entries.offerGroupId: shared by every entry offered the same time at once (NULL: a single offer).
-- waitlist_entries.offeredAt: when the offer was sent. NULL on existing entries; no data changes.
ALTER TABLE waitlist_entries
  ADD COLUMN offerGroupId VARCHAR(36) NULL,
  ADD COLUMN offeredAt DATETIME NULL,
  ADD INDEX waitlist_group_idx (artistId, offerGroupId);
