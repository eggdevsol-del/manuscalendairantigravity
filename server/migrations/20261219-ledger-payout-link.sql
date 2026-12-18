-- Apply before deploying per-payment payout dates. Adds empty columns and an index; no data changes.
-- Each card payment records the Stripe payout it went out in, filled by the payout_reconcile outbox
-- job. Old code ignores the columns. Register payout.created, payout.updated and
-- payout.reconciliation_completed on the Connect webhook endpoint in the Stripe Dashboard, beside
-- payout.paid and payout.failed, or nothing fills.
ALTER TABLE payment_ledger
  ADD COLUMN stripePayoutId VARCHAR(255) NULL,
  ADD COLUMN payoutArrivalDate DATETIME NULL,
  ADD COLUMN payoutPaidAt DATETIME NULL;
CREATE INDEX ledger_payout_idx ON payment_ledger (stripePayoutId);
