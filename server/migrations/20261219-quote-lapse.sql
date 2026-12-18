-- Apply before deploying the lapsing-quotes release. Adds a status value and empty columns; existing quotes keep no expiry, so nothing lapses until an artist turns it on.
-- sessionPlans.expiresAt: when a quote lets its dates go (set only while the artist holds quoted dates).
-- sessionPlans.nudgedAt: when the client was last reminded to pay it. lapsedAt: when it lapsed.
-- artistSettings.quoteHoldHours: 24, 48 or 72, or NULL (no hold, today's behaviour).
-- artistSettings.remindQuote: 1 sends a half-way nudge automatically; 0 (the default) does not.
ALTER TABLE sessionPlans
  MODIFY COLUMN status ENUM('pending','accepted','declined','withdrawn','refunded','lapsed') NOT NULL DEFAULT 'pending',
  ADD COLUMN expiresAt DATETIME NULL,
  ADD COLUMN nudgedAt DATETIME NULL,
  ADD COLUMN lapsedAt DATETIME NULL,
  ADD INDEX sp_status_expires (status, expiresAt);
ALTER TABLE artistSettings
  ADD COLUMN quoteHoldHours INT NULL,
  ADD COLUMN remindQuote TINYINT NOT NULL DEFAULT 0;
