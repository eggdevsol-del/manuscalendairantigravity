-- Apply before deploying the free-times release. Adds two indexes; no data changes.
-- Busy time is read by overlap: proposed sittings by their start, and held move requests by artist,
-- status and start. InnoDB builds both online; run it outside the busiest hours.
ALTER TABLE sessionPlanItems ADD INDEX spi_starts_idx (startsAt);
ALTER TABLE reschedule_requests ADD INDEX reschedule_window_idx (artistId, status, startsAt);
