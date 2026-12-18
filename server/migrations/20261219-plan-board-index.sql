-- Apply before deploying the pending-bookings release. Adds one index; no data changes.
-- The calendar's pending board lists an artist's quotes still waiting for a deposit.
ALTER TABLE sessionPlans ADD INDEX sp_artist_status (artistId, status);
