-- Apply before deploying book now. Two new columns with defaults that keep every existing plan as a quote; one index. Every sessionPlans query reads them, so apply first.
-- sessionPlans.source: 'quote' (every plan an artist sends, and every plan made before this release) or 'booknow' (a client picked a time and paid without a quote).
-- sessionPlans.holdUntil: how long a book-now plan holds its time while the client pays; NULL on every quote. Separate from expiresAt, so the quote lapse job never touches it.
ALTER TABLE sessionPlans
  ADD COLUMN source VARCHAR(16) NOT NULL DEFAULT 'quote',
  ADD COLUMN holdUntil DATETIME NULL,
  ADD INDEX sessionPlans_artist_status_hold (artistId, status, holdUntil);
