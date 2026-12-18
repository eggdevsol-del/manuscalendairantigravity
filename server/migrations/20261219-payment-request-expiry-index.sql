-- Apply before deploying the lapsed payment link fix. Adds one index; no data changes.
-- The hourly job finds pending payment links past their 48 hours by status and expiry.
CREATE INDEX pr_status_expires_idx ON payment_requests (status, expiresAt);
