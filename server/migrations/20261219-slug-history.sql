-- Apply before deploying link-name checks. New empty table: a retired link name keeps pointing to the artist who used it.
-- When an artist changes their link name, the old name is kept here so their old links still reach their page and no other
-- artist can take it. Existing artists keep their current link names; no data changes.
CREATE TABLE artist_slug_history (
  slug VARCHAR(50) NOT NULL PRIMARY KEY,
  userId VARCHAR(64) NOT NULL,
  retiredAt TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT slug_history_user_fk FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
);
