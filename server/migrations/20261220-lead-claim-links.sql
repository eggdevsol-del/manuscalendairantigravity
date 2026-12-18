-- Apply before deploying emailed claim links. New table only; no data changes.
-- lead_claim_links: one row per emailed link that lets a signed-out requester follow their request
-- without a password. nonce is random; the link itself is an HMAC of id and nonce under the server
-- secret, so this table never holds a usable link. usedAt/usedByUserId make each link single use.
-- No foreign key (like waitlist_entries): account deletion removes a person's rows.
-- Old code never reads this table, so it keeps working if this runs first.
CREATE TABLE lead_claim_links (
  id INT AUTO_INCREMENT PRIMARY KEY,
  leadId INT NOT NULL,
  email VARCHAR(320) NOT NULL,
  nonce VARCHAR(64) NOT NULL,
  expiresAt DATETIME NOT NULL,
  usedAt DATETIME NULL,
  usedByUserId VARCHAR(64) NULL,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY lead_claim_email (email, createdAt),
  KEY lead_claim_lead (leadId)
);
