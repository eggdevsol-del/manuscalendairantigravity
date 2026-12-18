-- Apply before deploying public studio address. Adds one column, off for everyone; no data changes. Every artistSettings query reads it, so apply it first.
ALTER TABLE artistSettings ADD COLUMN showStudioAddress TINYINT NOT NULL DEFAULT 0;
