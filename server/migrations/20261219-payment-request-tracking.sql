-- Apply before deploying Send again and Seen on payment links. Adds three columns and fills lastSentAt from createdAt; no other data changes.
-- seenAt: when the client first opened the current link (shown to the artist only).
-- lastSentAt: when the current link was last sent. sendCount: how many times it has been sent.
ALTER TABLE payment_requests
  ADD COLUMN seenAt TIMESTAMP NULL,
  ADD COLUMN lastSentAt TIMESTAMP NULL,
  ADD COLUMN sendCount INT NOT NULL DEFAULT 1;
UPDATE payment_requests SET lastSentAt = createdAt WHERE lastSentAt IS NULL;
