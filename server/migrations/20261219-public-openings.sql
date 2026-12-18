-- Apply before deploying public openings. New settings default off; no artist's free time becomes visible until they turn it on.
-- artistSettings.publicOpenings: 1 shows 'Next opening' and pick-a-time on the artist's public page. 0 (the default) shows neither.
-- leads.requestedStartsAt: the opening a public requester picked (UTC), a preferred time only. NULL on existing leads; no data changes.
ALTER TABLE artistSettings ADD COLUMN publicOpenings TINYINT NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN requestedStartsAt DATETIME NULL;
